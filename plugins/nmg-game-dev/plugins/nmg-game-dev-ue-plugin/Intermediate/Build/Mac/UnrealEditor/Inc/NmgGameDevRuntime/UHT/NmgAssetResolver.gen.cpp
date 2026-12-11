// Copyright Epic Games, Inc. All Rights Reserved.
/*===========================================================================
	Generated code exported from UnrealHeaderTool.
	DO NOT modify this manually! Edit the corresponding .h files instead!
===========================================================================*/

#include "UObject/GeneratedCppIncludes.h"
#include "NmgAssetResolver.h"
#include "UObject/SoftObjectPath.h"

PRAGMA_DISABLE_DEPRECATION_WARNINGS
static_assert(!UE_WITH_CONSTINIT_UOBJECT, "This generated code can only be compiled with !UE_WITH_CONSTINIT_UOBJECT");
void EmptyLinkFunctionForGeneratedCodeNmgAssetResolver() {}

// ********** Begin Cross Module References ********************************************************
COREUOBJECT_API UScriptStruct* Z_Construct_UScriptStruct_FSoftObjectPath(ETypeConstructPhase);
ENGINE_API UClass* Z_Construct_UClass_UBlueprintFunctionLibrary(ETypeConstructPhase);
// ********** End Cross Module References **********************************************************

// ********** Begin Same Module References *********************************************************
UPackage* Z_Construct_UPackage__Script_NmgGameDevRuntime(ETypeConstructPhase);
NMGGAMEDEVRUNTIME_API UClass* Z_Construct_UClass_UNmgAssetResolver(ETypeConstructPhase);
NMGGAMEDEVRUNTIME_API UClass* Z_Construct_UClass_UNmgAssetResolver(ETypeConstructPhase);
// ********** End Same Module References ***********************************************************
#define UHT_STRUCT_BASE(INIT) UE::CodeGen::ConstInit::TCompiledInObjectPtr<const FStructBaseChain>(UE::Private::AsStructBaseChain(INIT))

// ********** Begin Class UNmgAssetResolver Function ResolveVariantPath ****************************
#ifdef UHT_STATICS
#error UHT_STATICS already defined
#endif
#define UHT_STATICS Z_Construct_UFunction_UNmgAssetResolver_ResolveVariantPath_Statics
struct UHT_STATICS
{
	struct NmgAssetResolver_eventResolveVariantPath_Parms
	{
		FSoftObjectPath ParentPath;
		FSoftObjectPath ReturnValue;
	};
#if WITH_METADATA
	static constexpr UECodeGen_Private::FMetaDataPairParam Type_MetaData[] = {
		{ "Category", "nmg-game-dev|Variants" },
#if !UE_BUILD_SHIPPING
		{ "Comment", "/**\n     * Resolve a parent asset path (no variant subfolder) to its platform-appropriate\n     * Desktop/ or Mobile/ variant. See steering/structure.md \xc2\xa7 split-variant convention.\n     *\n     * The \"parent path\" convention: the path ends with <ParentFolder>/<AssetName> where\n     * <AssetName> matches <ParentFolder>, with no Desktop/ or Mobile/ subfolder present.\n     * Example: /Game/Weapons/Katana/Katana \xe2\x86\x92 /Game/Weapons/Katana/Desktop/Katana (on Mac).\n     *\n     * Platform routing:\n     *   Windows, Mac, Linux  \xe2\x86\x92 Desktop/ variant\n     *   IOS, Android         \xe2\x86\x92 Mobile/ variant\n     *   Unknown platforms    \xe2\x86\x92 Desktop/ variant + LogNmgGameDev Warning\n     *\n     * On malformed input, logs a LogNmgGameDev warning and returns the input unchanged\n     * (never crashes, never returns an empty path).\n     */" },
#endif
		{ "DisplayName", "Resolve Variant Path" },
		{ "ModuleRelativePath", "Public/NmgAssetResolver.h" },
#if !UE_BUILD_SHIPPING
		{ "ToolTip", "Resolve a parent asset path (no variant subfolder) to its platform-appropriate\nDesktop/ or Mobile/ variant. See steering/structure.md \xc2\xa7 split-variant convention.\n\nThe \"parent path\" convention: the path ends with <ParentFolder>/<AssetName> where\n<AssetName> matches <ParentFolder>, with no Desktop/ or Mobile/ subfolder present.\nExample: /Game/Weapons/Katana/Katana \xe2\x86\x92 /Game/Weapons/Katana/Desktop/Katana (on Mac).\n\nPlatform routing:\n  Windows, Mac, Linux  \xe2\x86\x92 Desktop/ variant\n  IOS, Android         \xe2\x86\x92 Mobile/ variant\n  Unknown platforms    \xe2\x86\x92 Desktop/ variant + LogNmgGameDev Warning\n\nOn malformed input, logs a LogNmgGameDev warning and returns the input unchanged\n(never crashes, never returns an empty path)." },
#endif
	};
	static constexpr UECodeGen_Private::FMetaDataPairParam NewProp_ParentPath_MetaData[] = {
		{ "NativeConst", "" },
	};
#endif // WITH_METADATA

// ********** Begin Function ResolveVariantPath constinit property declarations ********************
	static const UECodeGen_Private::FStructPropertyParams NewProp_ParentPath;
	static const UECodeGen_Private::FStructPropertyParams NewProp_ReturnValue;
	static const UECodeGen_Private::FPropertyParamsBase* const PropPointers[];
// ********** End Function ResolveVariantPath constinit property declarations **********************
	static const UECodeGen_Private::FFunctionParams FuncParams;
};

// ********** Begin Function ResolveVariantPath Property Definitions *******************************
const UECodeGen_Private::FStructPropertyParams UHT_STATICS::NewProp_ParentPath = { "ParentPath", nullptr, (EPropertyFlags)0x0010000008000182, UECodeGen_Private::EPropertyGenFlags::Struct, nullptr, nullptr, 1, STRUCT_OFFSET(NmgAssetResolver_eventResolveVariantPath_Parms, ParentPath), Z_Construct_UScriptStruct_FSoftObjectPath, METADATA_PARAMS(UE_ARRAY_COUNT(NewProp_ParentPath_MetaData), NewProp_ParentPath_MetaData) }; // af11f93e8a98b61a8502d3dfb50f3175321d399c
const UECodeGen_Private::FStructPropertyParams UHT_STATICS::NewProp_ReturnValue = { "ReturnValue", nullptr, (EPropertyFlags)0x0010000000000580, UECodeGen_Private::EPropertyGenFlags::Struct, nullptr, nullptr, 1, STRUCT_OFFSET(NmgAssetResolver_eventResolveVariantPath_Parms, ReturnValue), Z_Construct_UScriptStruct_FSoftObjectPath, METADATA_PARAMS(0, nullptr) }; // af11f93e8a98b61a8502d3dfb50f3175321d399c
const UECodeGen_Private::FPropertyParamsBase* const UHT_STATICS::PropPointers[] = {
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_ParentPath,
	(const UECodeGen_Private::FPropertyParamsBase*)&UHT_STATICS::NewProp_ReturnValue,
};
static_assert(UE_ARRAY_COUNT(UHT_STATICS::PropPointers) < 2048);
// ********** End Function ResolveVariantPath Property Definitions *********************************
const UECodeGen_Private::FFunctionParams UHT_STATICS::FuncParams = { { (FTypeConstructFunc*)Z_Construct_UClass_UNmgAssetResolver, nullptr, "ResolveVariantPath", UHT_STATICS::PropPointers, UE_ARRAY_COUNT(UHT_STATICS::PropPointers), DataSizeOf<UHT_STATICS::NmgAssetResolver_eventResolveVariantPath_Parms>(), RF_Public|RF_Transient|RF_MarkAsNative, (EFunctionFlags)0x14422401, 0, 0, METADATA_PARAMS(UE_ARRAY_COUNT(UHT_STATICS::Type_MetaData), UHT_STATICS::Type_MetaData)},  };
static_assert(sizeof(UHT_STATICS::NmgAssetResolver_eventResolveVariantPath_Parms) < MAX_uint16);
UFunction* Z_Construct_UFunction_UNmgAssetResolver_ResolveVariantPath(ETypeConstructPhase Phase)
{
	static UFunction* ReturnFunction = nullptr;
	if (!ReturnFunction)
	{
		UECodeGen_Private::ConstructUFunction(&ReturnFunction, UHT_STATICS::FuncParams);
	}
	return ReturnFunction;
}
#undef UHT_STATICS
DEFINE_FUNCTION(UNmgAssetResolver::execResolveVariantPath)
{
	P_GET_STRUCT_REF(FSoftObjectPath,Z_Param_Out_ParentPath);
	P_FINISH;
	P_NATIVE_BEGIN;
	*(FSoftObjectPath*)Z_Param__Result=UNmgAssetResolver::ResolveVariantPath(Z_Param_Out_ParentPath);
	P_NATIVE_END;
}
// ********** End Class UNmgAssetResolver Function ResolveVariantPath ******************************

// ********** Begin Class UNmgAssetResolver ********************************************************
#ifdef UHT_STATICS
#error UHT_STATICS already defined
#endif
#define UHT_STATICS Z_Construct_UClass_UNmgAssetResolver_Statics
struct UHT_STATICS
{
#if WITH_METADATA
	static constexpr UECodeGen_Private::FMetaDataPairParam Type_MetaData[] = {
		{ "IncludePath", "NmgAssetResolver.h" },
		{ "ModuleRelativePath", "Public/NmgAssetResolver.h" },
	};
#endif // WITH_METADATA

// ********** Begin Class UNmgAssetResolver constinit property declarations ************************
// ********** End Class UNmgAssetResolver constinit property declarations **************************
	static constexpr UE::CodeGen::FClassNativeFunction Funcs[] = {
		{ .NameUTF8 = UTF8TEXT("ResolveVariantPath"), .Pointer = &UNmgAssetResolver::execResolveVariantPath },
	};
	static FTypeConstructFunc* DependentSingletons[];
	static constexpr FClassFunctionLinkInfo FuncInfo[] = {
		{ &Z_Construct_UFunction_UNmgAssetResolver_ResolveVariantPath, "ResolveVariantPath" }, // 87640bdb0294eeb1243f165bff76152efe9b0b32
	};
	static_assert(UE_ARRAY_COUNT(FuncInfo) < 2048);
	static constexpr FCppClassTypeInfoStatic StaticCppClassTypeInfo = {
		TCppClassTypeTraits<UNmgAssetResolver>::IsAbstract,
	};
	static const UECodeGen_Private::FClassParams ClassParams;
}; // struct UHT_STATICS
FTypeConstructFunc* UHT_STATICS::DependentSingletons[] = {
	(FTypeConstructFunc*)Z_Construct_UClass_UBlueprintFunctionLibrary,
	(FTypeConstructFunc*)Z_Construct_UPackage__Script_NmgGameDevRuntime,
};
static_assert(UE_ARRAY_COUNT(UHT_STATICS::DependentSingletons) < 16);
const UECodeGen_Private::FClassParams UHT_STATICS::ClassParams = {
	&Z_Construct_UClass_UNmgAssetResolver,
	nullptr,
	&StaticCppClassTypeInfo,
	DependentSingletons,
	FuncInfo,
	nullptr,
	nullptr,
	UE_ARRAY_COUNT(DependentSingletons),
	UE_ARRAY_COUNT(FuncInfo),
	0,
	0,
	0x001000A0u,
	METADATA_PARAMS(UE_ARRAY_COUNT(UHT_STATICS::Type_MetaData), UHT_STATICS::Type_MetaData)
};
static void UNmgAssetResolver_StaticRegisterNativesUNmgAssetResolver()
{
	UClass* Class = UNmgAssetResolver::StaticClass();
	FNativeFunctionRegistrar::RegisterFunctions(Class, 		MakeConstArrayView(UHT_STATICS::Funcs));
}
FClassRegistrationInfo Z_Registration_Info_UClass_UNmgAssetResolver;
UClass* Z_Construct_UClass_UNmgAssetResolver(ETypeConstructPhase Phase)
{
	if (Phase == ETypeConstructPhase::Inner)
	{
		using TClass = UNmgAssetResolver;
		if (!Z_Registration_Info_UClass_UNmgAssetResolver.InnerSingleton)
		{
			GetPrivateStaticClassBody(
				TClass::StaticPackage(),
				TEXT("NmgAssetResolver"),
				Z_Registration_Info_UClass_UNmgAssetResolver.InnerSingleton,
				UNmgAssetResolver_StaticRegisterNativesUNmgAssetResolver,
				DataSizeOf<TClass>(),
				alignof(TClass),
				TClass::StaticClassFlags,
				TClass::StaticClassCastFlags(),
				TClass::StaticConfigName(),
				(UClass::ClassConstructorType)InternalConstructor<TClass>,
				(UClass::ClassVTableHelperCtorCallerType)InternalVTableHelperCtorCaller<TClass>,
				UOBJECT_CPPCLASS_STATICFUNCTIONS_FORCLASS(TClass),
				&TClass::Super::StaticClass,
				&TClass::WithinClass::StaticClass
			);
		}
		return Z_Registration_Info_UClass_UNmgAssetResolver.InnerSingleton;
	}
	if (!Z_Registration_Info_UClass_UNmgAssetResolver.OuterSingleton)
	{
		UECodeGen_Private::ConstructUClass(Z_Registration_Info_UClass_UNmgAssetResolver.OuterSingleton, UHT_STATICS::ClassParams);
	}
	return Z_Registration_Info_UClass_UNmgAssetResolver.OuterSingleton;
}
#undef UHT_STATICS
UNmgAssetResolver::UNmgAssetResolver(const FObjectInitializer& ObjectInitializer) : Super(ObjectInitializer) {}
DEFINE_VTABLE_PTR_HELPER_CTOR_NS(, UNmgAssetResolver);
UNmgAssetResolver::~UNmgAssetResolver() {}
// ********** End Class UNmgAssetResolver **********************************************************

// ********** Begin Registration *******************************************************************
#ifdef UHT_STATICS
#error UHT_STATICS already defined
#endif
#define UHT_STATICS Z_CompiledInDeferFile_FID_Volumes_Fast_Brick_source_repos_nmg_game_dev_plugins_nmg_game_dev_ue_plugin_Source_NmgGameDevRuntime_Public_NmgAssetResolver_h__Script_NmgGameDevRuntime_Statics
struct UHT_STATICS
{
	static constexpr FClassRegisterCompiledInInfo ClassInfo[] = {
		{ Z_Construct_UClass_UNmgAssetResolver, TEXT("UNmgAssetResolver"), &Z_Registration_Info_UClass_UNmgAssetResolver, CONSTRUCT_RELOAD_VERSION_INFO(FClassReloadVersionInfo, sizeof(UNmgAssetResolver), 2775082284U) },
	};
}; // UHT_STATICS 
static FRegisterCompiledInInfo Z_CompiledInDeferFile_FID_Volumes_Fast_Brick_source_repos_nmg_game_dev_plugins_nmg_game_dev_ue_plugin_Source_NmgGameDevRuntime_Public_NmgAssetResolver_h__Script_NmgGameDevRuntime_3772dff511aa064c2c8757f8d366cf1726b9ed1c{
	TEXT("/Script/NmgGameDevRuntime"),
	UHT_STATICS::ClassInfo, UE_ARRAY_COUNT(UHT_STATICS::ClassInfo),
	nullptr, 0,
	nullptr, 0,
	nullptr, 0,
};
#undef UHT_STATICS
// ********** End Registration *********************************************************************
#undef UHT_STRUCT_BASE

PRAGMA_ENABLE_DEPRECATION_WARNINGS
